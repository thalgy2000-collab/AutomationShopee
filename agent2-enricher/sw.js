/**
 * sw.js — Service Worker Oficial da Sala dos Agentes (AutomationShopee)
 * Responsável por exibir notificações nativas estilo Slack em segundo plano
 * via registration.showNotification() e focar/abrir a conversa exata ao clicar.
 */

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('message', (event) => {
  const payload = event.data || {};

  if (payload.type === 'SHOW_NOTIFICATION') {
    const title = String(payload.title || 'Sala dos Agentes · Esteira');
    const rawOpts = payload.options || {};

    const notifOptions = {
      body: String(rawOpts.body || ''),
      icon: rawOpts.icon || '/favicon.png',
      badge: rawOpts.badge || '/favicon.png',
      tag: rawOpts.tag || `agente:esteira:evento:${Date.now()}`,
      renotify: rawOpts.renotify !== false,
      requireInteraction: Boolean(rawOpts.requireInteraction),
      silent: Boolean(rawOpts.silent),
      timestamp: Number(rawOpts.timestamp) || Date.now(),
      data: rawOpts.data || {},
      actions: Array.isArray(rawOpts.actions) && rawOpts.actions.length > 0
        ? rawOpts.actions
        : [
            { action: 'open_chat', title: 'Abrir conversa' },
            { action: 'dismiss', title: 'Dispensar' }
          ]
    };

    const promise = self.registration
      .showNotification(title, notifOptions)
      .then(() => {
        if (event.ports && event.ports[0]) {
          event.ports[0].postMessage({ ok: true, tag: notifOptions.tag });
        }
      })
      .catch((err) => {
        if (event.ports && event.ports[0]) {
          event.ports[0].postMessage({ ok: false, error: err?.message || String(err) });
        }
      });

    event.waitUntil(promise);
    return;
  }

  if (payload.type === 'CLOSE_NOTIFICATIONS') {
    const targetAgentId = payload.agentId || null;
    const targetTag = payload.tag || null;
    const promise = self.registration
      .getNotifications(targetTag ? { tag: targetTag } : undefined)
      .then((list) => {
        for (const n of list) {
          if (!targetAgentId || n.data?.agentId === targetAgentId || !n.data?.agentId) {
            n.close();
          }
        }
      })
      .catch(() => {});
    event.waitUntil(promise);
    return;
  }

  if (payload.type === 'FOCUS_MAIN_CLIENT') {
    const promise = self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then(async (clientList) => {
        for (const client of clientList) {
          try {
            const url = new URL(client.url);
            if (
              url.pathname === '/' ||
              url.pathname.includes('painel') ||
              url.pathname.startsWith('/chat') ||
              url.pathname.startsWith('/agent')
            ) {
              if ('focus' in client) {
                await client.focus();
              }
              break;
            }
          } catch {}
        }
      })
      .catch(() => {});
    event.waitUntil(promise);
  }
});

self.addEventListener('notificationclick', (event) => {
  const notification = event.notification;
  const action = event.action;
  const data = notification?.data || {};

  notification.close();

  // Botão "Dispensar": apenas fecha a notificação sem abrir ou focar janela
  if (action === 'dismiss') {
    return;
  }

  const targetAgentId = data.agentId || 'group_room';
  const targetMessageId = data.messageId || null;
  const targetSku = data.sku || null;
  const fallbackUrl =
    data.url ||
    `/painel.html?agent=${encodeURIComponent(targetAgentId)}${
      targetMessageId ? `&msg=${encodeURIComponent(targetMessageId)}` : ''
    }`;

  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then(async (clientList) => {
        let matchedClient = null;
        for (const client of clientList) {
          try {
            const url = new URL(client.url);
            if (
              url.pathname === '/' ||
              url.pathname.includes('painel') ||
              url.pathname.startsWith('/chat') ||
              url.pathname.startsWith('/agent')
            ) {
              matchedClient = client;
              break;
            }
          } catch {}
        }

        if (!matchedClient && clientList.length > 0) {
          matchedClient = clientList[0];
        }

        if (matchedClient) {
          try {
            if ('focus' in matchedClient) {
              await matchedClient.focus();
            }
          } catch {}
          matchedClient.postMessage({
            type: 'SW_NOTIFICATION_CLICK',
            agentId: targetAgentId,
            messageId: targetMessageId,
            sku: targetSku,
            action: action || 'click'
          });
          return;
        }

        if (self.clients.openWindow) {
          await self.clients.openWindow(fallbackUrl);
        }
      })
  );
});
