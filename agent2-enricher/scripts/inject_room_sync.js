import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const painelPath = path.resolve(__dirname, '../painel.html');
const rootPainelPath = path.resolve(__dirname, '../../painel.html');

let content = fs.readFileSync(painelPath, 'utf8');

const syncCode = `
    let isRoomSyncing = false;
    async function syncRoomMessagesInPlace() {
      if (isRoomSyncing) return;
      isRoomSyncing = true;
      try {
        const feed = document.getElementById('chat-feed-group_room');
        if (!feed) return;
        const res = await fetch('/api/chats/group_room?limit=15', { headers: getPanelAuthHeaders() });
        const data = await res.json();
        if (!data || !data.messages) return;

        data.messages.forEach(msg => {
          // 1. Atualização in-place do card de progresso
          if (msg.id && msg.id.startsWith('pipeline_progress_')) {
            const cardEl = feed.querySelector('[data-msg-id="' + msg.id + '"] .msg-bot-text');
            if (cardEl && cardEl.innerHTML !== msg.content) {
              cardEl.innerHTML = msg.content;
            }
          }
          // 2. Inserção de mensagens novas que ainda não estejam no feed
          const existing = feed.querySelector('[data-msg-id="' + msg.id + '"]');
          if (!existing) {
            const extraHtml = msg.metadata?.extraHtml || '';
            appendBotMessage('group_room', msg.content, extraHtml, {
              id: msg.id,
              type: msg.type,
              status: msg.status,
              createdAt: msg.createdAt,
              metadata: msg.metadata,
              persist: false
            });
          }
        });
      } catch (e) {
      } finally {
        isRoomSyncing = false;
      }
    }
`;

const targetPoll = 'async function pollStatusAndLogs() {';
if (content.includes(targetPoll) && !content.includes('syncRoomMessagesInPlace()')) {
  content = content.replace(targetPoll, syncCode + '\n    ' + targetPoll);
  
  const targetInsidePoll = 'const config = AGENT_CONFIGS[currentAgent];';
  content = content.replace(targetInsidePoll, targetInsidePoll + "\n        if (currentAgent === 'group_room') syncRoomMessagesInPlace();");

  fs.writeFileSync(painelPath, content, 'utf8');
  fs.writeFileSync(rootPainelPath, content, 'utf8');
  console.log('✓ Successfully injected syncRoomMessagesInPlace into painel.html');
} else {
  console.log('Already present or targetPoll not found');
}
