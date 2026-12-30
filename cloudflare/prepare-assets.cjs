'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { buildCatalog } = require('../scripts/mod-catalog.cjs');

const archive = 'engine/data/earth/earth.planet.zip';
const limit = 25 * 1024 * 1024;
const source = 'https://github.com/yuuranku/planet-simulation';

function split(file) {
    const size = fs.statSync(file).size;
    if (size < 2 || size > 2 * limit) throw new Error(`${file}: ${size} 字节，允许 2 至 ${2 * limit} 字节`);
    const bytes = fs.readFileSync(file);
    const mid = Math.ceil(size / 2);
    fs.writeFileSync(file + '.001', bytes.subarray(0, mid), { flag: 'wx' });
    fs.writeFileSync(file + '.002', bytes.subarray(mid), { flag: 'wx' });
    const restored = createHash('sha256');
    let total = 0;
    for (const suffix of ['.001', '.002']) {
        const part = fs.readFileSync(file + suffix);
        total += part.length;
        restored.update(part);
    }
    const hash = createHash('sha256').update(bytes).digest('hex');
    if (total !== size || restored.digest('hex') !== hash) throw new Error(`${file}: 分片校验失败`);
    console.log(`${file}: ${size} 字节，SHA-256 ${hash}`);
    fs.unlinkSync(file);
}

function credit(html) {
    const name = '星球推演 · 世界生成器';
    if (html.includes(source) && html.includes(name)) return html;
    const brand = /<button type="button" class="brand"[^>]*>[\s\S]*?<\/button>/;
    if (!brand.test(html)) throw new Error('index.html: 找不到首页署名位置，请检查上游布局');
    const link = `<a href="${source}" target="_blank" rel="noopener noreferrer" style="color:inherit;font:11px/14px var(--sans);white-space:nowrap">${name} · 源码</a>`;
    return html.replace(brand, (button) => `<div style="display:grid;gap:2px;flex:none">${button}${link}</div>`);
}

function adaptGlobe(file) {
    const script = fs.readFileSync(file, 'utf8');
    // 两个读取器已将 index.html 转成目录 URL。只在此处转换地球仪的物理请求路径。
    const anchor = String.raw`.replace(/(^|\/)index\.html$/, `;
    const matches = ['"', "'"].map((q) => `${anchor}${q}$1./${q})`).filter((s) => script.includes(s));
    if (matches.length !== 1 || script.split(anchor).length !== 2) {
        throw new Error(`${file}: 模组路径适配点变化，请核对上游加载逻辑`);
    }
    const clean = String.raw`.replace(/^engine\/globe\/globe\.html$/, 'engine/globe/globe')`;
    fs.writeFileSync(file, script.replace(matches[0], (match) => match + clean));
}

function checkLimits(root) {
    let count = 0;
    for (const relative of fs.readdirSync(root, { recursive: true })) {
        const stat = fs.lstatSync(path.join(root, relative));
        if (stat.isDirectory()) continue;
        if (!stat.isFile()) throw new Error(`不支持的部署文件：${relative}`);
        if (stat.size > limit) throw new Error(`${relative}: ${stat.size} 字节，限制 ${limit} 字节`);
        count++;
    }
    if (count > 20000) throw new Error(`${root}: ${count} 个文件，限制 20000`);
    return count;
}

function prepare(root) {
    const out = path.join(root, 'dist-cloudflare');
    const target = (file) => path.join(out, file);
    if (fs.existsSync(out)) {
        if (fs.lstatSync(out).isSymbolicLink() || !fs.existsSync(target('_routes.json'))) {
            throw new Error(`拒绝清理未知目录：${out}`);
        }
        fs.rmSync(out, { recursive: true });
    }
    fs.cpSync(path.join(root, 'site'), out, { recursive: true });
    try {
        const home = target('index.html');
        fs.writeFileSync(home, credit(fs.readFileSync(home, 'utf8')));
        adaptGlobe(target('engine/app/mod-launch.js'));
        adaptGlobe(target('__mods/sw.js'));
        // 模组清单描述浏览器看到的完整 ZIP 和署名后的首页，而非内部两片。
        const catalog = buildCatalog(out);
        if (catalog.entries.globe?.path !== 'engine/globe/globe.html') throw new Error('地球仪入口已变化');
        fs.writeFileSync(target('mod-catalog.json'), JSON.stringify(catalog) + '\n');
        fs.writeFileSync(
            target('_headers'),
            '/*\n  Cross-Origin-Opener-Policy: same-origin\n  Cross-Origin-Embedder-Policy: require-corp\n',
            { flag: 'wx' }
        );
        split(target(archive));
        for (const file of ['LICENSE', 'NOTICE.md']) fs.copyFileSync(path.join(root, file), target(file));
        fs.cpSync(path.join(root, 'android/assets/licenses'), target('licenses'), { recursive: true });
        const routes = { version: 1, include: ['/' + archive], exclude: [] };
        fs.writeFileSync(target('_routes.json'), JSON.stringify(routes) + '\n', { flag: 'wx' });
        console.log(`部署检查通过：${checkLimits(out)} 个文件`);
    } catch (error) {
        fs.rmSync(out, { recursive: true });
        throw error;
    }
}

module.exports = { prepare, split, checkLimits, credit };
