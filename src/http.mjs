import { api } from './game.mjs';

export function handle(assets) {
  return async (request, env, ip) => {
    const url = new URL(request.url);
    try {
      if (url.pathname.startsWith('/api/')) return await api(request, env, Date.now(), ip);
      const asset = assets[url.pathname];
      if (!asset || !['HEAD', 'GET'].includes(request.method)) return new Response('Не найдено', { status: 404 });
      return new Response(request.method === 'HEAD' ? null : asset.body(), {
        headers: {
          'content-type': asset.type,
          'cache-control': asset.cache ?? 'no-cache',
          'x-content-type-options': 'nosniff',
          'referrer-policy': 'same-origin',
          'content-security-policy': "default-src 'self'; base-uri 'none'; form-action 'self'; object-src 'none'",
        },
      });
    } catch (error) {
      console.error(error);
      return Response.json({ error: 'Сервер временно недоступен. Попробуй ещё раз.' }, {
        status: 500, headers: { 'cache-control': 'no-store' },
      });
    }
  };
}
