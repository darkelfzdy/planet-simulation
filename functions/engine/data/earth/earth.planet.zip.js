// Pages 按文件路径注册该函数。保留原 ZIP URL，分片只通过静态资源绑定读取。
export async function onRequest({ request, env }) {
    if (!['GET', 'HEAD'].includes(request.method)) {
        return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
    }
    const headers = { 'Content-Type': 'application/zip' };
    const parts = [];
    const cancel = () => {
        for (const part of parts) part.body?.cancel().catch(() => {});
    };
    try {
        for (const suffix of ['001', '002']) {
            const url = new URL(`/engine/data/earth/earth.planet.zip.${suffix}`, request.url);
            const part = await env.ASSETS.fetch(url);
            parts.push(part);
            if (part.status !== 200 || !part.body || /text\/html/i.test(part.headers.get('content-type') || '')) {
                throw new Error(`分片 ${suffix} 不可用`);
            }
        }
        if (request.method === 'HEAD') {
            cancel();
            return new Response(null, { headers });
        }
        const { readable, writable } = new TransformStream();
        parts[0].body
            .pipeTo(writable, { preventClose: true })
            .then(() => parts[1].body.pipeTo(writable))
            .catch(async (error) => {
                cancel();
                await writable.abort(error).catch(() => {});
                console.error('地球档案传输中断', error);
            });
        return new Response(readable, { headers });
    } catch (error) {
        cancel();
        console.error('地球档案读取失败', error);
        return new Response(null, { status: 502, headers: { 'Cache-Control': 'no-store' } });
    }
}
