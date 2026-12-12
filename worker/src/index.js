/**
 * 🌐 Cloudflare Worker entry point for Liar's Deck (liarsdeck-worker).
 * Routes 4-digit numeric room codes to isolated LiarsDeckRoom Durable Objects via idFromName(roomCode).
 */

import { LiarsDeckRoom } from './room.js';

export { LiarsDeckRoom };

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Upgrade',
};

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...CORS_HEADERS,
    },
  });
}

/**
 * Extract and validate a 4-digit numeric room code from supported URL patterns:
 * - /room/1234
 * - /room/1234/info
 * - /ws/1234
 * - /?room=1234
 */
export function extractRoomCode(url) {
  const pathMatch = url.pathname.match(/^\/(?:room|ws)\/([^/]+)(?:\/(info))?\/?$/);
  if (pathMatch) {
    return {
      rawCode: decodeURIComponent(pathMatch[1]),
      isInfo: pathMatch[2] === 'info',
    };
  }
  const queryCode = url.searchParams.get('room');
  if (queryCode !== null) {
    return { rawCode: queryCode, isInfo: false };
  }
  return null;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (url.pathname === '/' || url.pathname === '/health') {
      return jsonResponse({
        ok: true,
        service: 'liarsdeck-worker',
        endpoints: {
          websocket: '/room/:4digitCode?name=<暱稱>&avatar=<emoji>',
          info: '/room/:4digitCode/info',
        },
      });
    }

    const extracted = extractRoomCode(url);
    if (!extracted) {
      return jsonResponse(
        { error: 'NOT_FOUND', message: '請連線至 /room/<4碼數字房號>' },
        404
      );
    }

    const { rawCode } = extracted;
    if (!/^\d{4}$/.test(rawCode)) {
      return jsonResponse(
        { error: 'INVALID_ROOM_CODE', message: '房號必須為 4 碼數字（例如 0482）' },
        400
      );
    }

    const id = env.LIARS_ROOM.idFromName(rawCode);
    const stub = env.LIARS_ROOM.get(id);

    // Forward original request with canonical room code header
    const forwardedHeaders = new Headers(request.headers);
    forwardedHeaders.set('X-Room-Code', rawCode);
    const forwardedRequest = new Request(request.url, {
      method: request.method,
      headers: forwardedHeaders,
    });

    return stub.fetch(forwardedRequest);
  },
};
