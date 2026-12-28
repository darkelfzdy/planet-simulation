'use strict';

const { execFileSync, spawnSync } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const { prepare } = require('./prepare-assets.cjs');

const root = path.resolve(__dirname, '..');
const target = 'wasm32-unknown-unknown';
const rust = '1.101.0';
process.chdir(root);
process.env.PATH = [path.join(os.homedir(), '.cargo', 'bin'), process.env.PATH].join(path.delimiter);

function run(command, ...args) {
    const label = [command, ...args].join(' ');
    console.time(label);
    execFileSync(command, args, { stdio: 'inherit' });
    console.timeEnd(label);
}

console.log('Node.js', process.version);
if (spawnSync('rustup', ['--version']).error?.code === 'ENOENT') {
    if (process.env.CF_PAGES !== '1') throw new Error('本地请先安装 rustup 和 Rust stable');
    const installer = execFileSync('curl', ['-fsSL', 'https://sh.rustup.rs']);
    execFileSync('sh', ['-s', '--', '-y', '--default-toolchain', 'none', '--no-modify-path'], {
        input: installer,
        stdio: ['pipe', 'inherit', 'inherit']
    });
}
if (process.env.CF_PAGES === '1') {
    run('rustup', 'toolchain', 'install', rust, '--profile', 'minimal', '--target', target, '--no-self-update');
    process.env.RUSTUP_TOOLCHAIN = rust;
} else {
    run('rustup', 'target', 'add', target);
}
run('rustc', '--version');
for (const script of ['build:all', 'build:wasm', 'verify:package']) run('npm', 'run', script);
prepare(root);
