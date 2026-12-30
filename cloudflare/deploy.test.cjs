'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { createHash } = require('node:crypto');
const { prepare, split, checkLimits, credit } = require('./prepare-assets.cjs');

const root = path.resolve(__dirname, '..');
const archive = '/engine/data/earth/earth.planet.zip';
// 仓库为 CommonJS；Pages 将 .js 函数加载为 ES 模块。
const code = fs.readFileSync(path.join(root, 'functions', archive + '.js'));
const handler = import(`data:text/javascript;base64,${code.toString('base64')}`);

function temp(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'planet-pages-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
}

for (const size of [4, 5]) {
    test(`切割 ${size} 字节保持顺序`, (t) => {
        const file = path.join(temp(t), 'earth');
        const data = Buffer.from([0, 255, 64, 3, 11]).subarray(0, size);
        fs.writeFileSync(file, data);
        split(file);
        const a = fs.readFileSync(file + '.001');
        const b = fs.readFileSync(file + '.002');
        assert.equal(a.length, Math.ceil(size / 2));
        assert.deepEqual(Buffer.concat([a, b]), data);
    });
}

test('拒绝缺失、空或超过两片容量的档案，检查其他资源边界', (t) => {
    const dir = temp(t);
    const file = path.join(dir, 'overflow.bin');
    assert.throws(() => split(file), /ENOENT/);
    fs.writeFileSync(file, '');
    assert.throws(() => split(file), /0 字节/);
    fs.truncateSync(file, 25 * 1024 * 1024);
    assert.equal(checkLimits(dir), 1);
    fs.truncateSync(file, 50 * 1024 * 1024 + 1);
    assert.throws(() => split(file), /52428801/);
    assert.throws(() => checkLimits(dir), /overflow.bin.*26214400/);
});

test('真实构建副本重复生成，清单、路由和原件保持一致', async (t) => {
    const dir = temp(t);
    for (const file of ['site', 'android/assets/licenses', 'LICENSE', 'NOTICE.md']) {
        fs.cpSync(path.join(root, file), path.join(dir, file), { recursive: true });
    }
    const read = (file) => fs.readFileSync(path.join(dir, file));
    const original = read('site' + archive);
    const home = read('site/index.html');
    const readers = ['engine/app/mod-launch.js', '__mods/sw.js'];
    const originals = readers.map((file) => read('site/' + file));
    prepare(dir);
    prepare(dir);
    assert.deepEqual(read('site' + archive), original);
    assert.deepEqual(read('site/index.html'), home);
    assert.throws(() => read('dist-cloudflare' + archive), /ENOENT/);
    const routes = JSON.parse(read('dist-cloudflare/_routes.json'));
    assert.deepEqual(routes, { version: 1, include: [archive], exclude: [] });
    const html = read('dist-cloudflare/index.html').toString();
    assert.match(html, /github.com\/yuuranku\/planet-simulation/);
    assert.equal(credit(html), html);
    const { files } = JSON.parse(read('dist-cloudflare/mod-catalog.json'));
    const hash = (data) => createHash('sha256').update(data).digest('hex');
    assert.equal(files['index.html'].sha256, hash(html));
    assert.equal(files[archive.slice(1)].sha256, hash(original));
    const headers = read('dist-cloudflare/_headers').toString();
    assert.match(headers, /^\/\*\n  Cross-Origin-Opener-Policy: same-origin\n  Cross-Origin-Embedder-Policy: require-corp\n$/);
    assert.equal(files[readers[0]].sha256, hash(read('dist-cloudflare/' + readers[0])));
    // 执行部署副本中的实际读取函数，截获请求，避免依赖浏览器和网络。
    for (const [i, file] of readers.entries()) {
        assert.deepEqual(read('site/' + file), originals[i]);
        const script = read('dist-cloudflare/' + file).toString();
        const body = script.match(i ? /^async function original\([\s\S]*?^}/m : /^  async function load\([\s\S]*?^  }/m);
        const base = 'https://example.org/';
        const load = vm.runInNewContext(`(${body[0]})`, {
            URL, Headers, Response, base, android: false,
            fetch(url, options) {
                assert.equal(options.redirect, 'error');
                return new Response(url.href);
            }
        });
        for (const [logical, physical] of [
            ['engine/globe/globe.html', 'engine/globe/globe'],
            ['engine/index.html', 'engine/'],
            ['other/globe.html', 'other/globe.html']
        ]) {
            const response = i ? await load(new Request(base + '?v=1'), logical, {}) : await load(logical);
            assert.equal(await response.text(), base + physical + (i ? '?v=1' : ''));
        }
    }
    fs.writeFileSync(path.join(dir, 'site/__mods/sw.js'), '/* changed upstream */');
    assert.throws(() => prepare(dir), /模组路径适配点变化/);
    assert.equal(fs.existsSync(path.join(dir, 'dist-cloudflare')), false);
});

async function request(method, fetch) {
    const req = new Request('https://example.org' + archive + '?build=test', { method });
    return (await handler).onRequest({ request: req, env: { ASSETS: { fetch } } });
}

test('仅取固定路径，按序转发两片，HEAD 无正文，POST 不读取资源', async () => {
    const paths = [];
    const fetch = (url) => {
        paths.push(url.href);
        return new Response(new Uint8Array([paths.length, 255]));
    };
    const response = await request('GET', fetch);
    assert.deepEqual(
        paths,
        ['001', '002'].map((n) => `https://example.org${archive}.${n}`)
    );
    assert.equal(response.headers.get('content-type'), 'application/zip');
    assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [1, 255, 2, 255]);
    assert.equal((await request('HEAD', fetch)).body, null);
    assert.equal((await request('POST', assert.fail)).status, 405);
});

test('第二片返回 404 或回退首页时拒绝下载', async (t) => {
    t.mock.method(console, 'error', () => {});
    for (const bad of [
        new Response(null, { status: 404 }),
        new Response('首页', { headers: { 'Content-Type': 'text/html' } })
    ]) {
        const result = await request('GET', (url) => (url.pathname.endsWith('001') ? new Response('zip') : bad));
        assert.equal(result.status, 502);
    }
});

test('第二片中断时不能将截断响应读作成功', async (t) => {
    t.mock.method(console, 'error', () => {});
    const broken = new ReadableStream({
        pull(controller) {
            controller.error(new Error('中断'));
        }
    });
    const result = await request('GET', (url) => new Response(url.pathname.endsWith('001') ? 'zip' : broken));
    await assert.rejects(result.arrayBuffer(), /中断/);
});
